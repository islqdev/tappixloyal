UPDATE api_keys
SET scopes=array_append(scopes,'customers.resolve')
WHERE 'transactions.write'=ANY(scopes) AND NOT 'customers.resolve'=ANY(scopes);
